import {
  All,
  Controller,
  Get,
  Headers,
  Req,
  Res,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AllConfigType } from '@config/config.type';
import { mcpResource, publicBase } from '@modules/sso/mcp-resource';
import { Public } from '@utils/decorators/public-route.decorator';
import { McpHttpError, McpService } from './mcp.service';

/**
 * MCP endpoint (cortex-mcp-server, "MCP endpoint"): stateless Streamable HTTP — each POST is independent.
 * Global guards bypass it (`@Public`): the service validates the MCP client token itself.
 */
@ApiExcludeController()
@Controller({ path: 'mcp', version: VERSION_NEUTRAL })
export class McpController {
  constructor(private readonly mcp: McpService) {}

  @Public()
  @All()
  async handle(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Headers('authorization') authorization?: string,
  ) {
    let caller;
    try {
      caller = await this.mcp.authenticate(authorization);
    } catch (e) {
      if (!(e instanceof McpHttpError)) throw e;
      if (e.challenge)
        reply.header(
          'www-authenticate',
          `Bearer resource_metadata="${this.mcp.resourceMetadataUrl()}"`,
        );
      return reply
        .status(e.getStatus())
        .send({ error: e.code, error_description: e.message });
    }
    if (req.method !== 'POST')
      return reply
        .status(405)
        .header('allow', 'POST')
        .send({ error: 'method_not_allowed' });
    const server = this.mcp.server(caller);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    reply.hijack();
    reply.raw.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req.raw, reply.raw, req.body);
  }
}

/** Metadata for MCP clients: protected resource (RFC 9728) and authorization server (RFC 8414). */
@ApiExcludeController()
@Controller({ path: '.well-known', version: VERSION_NEUTRAL })
export class McpMetadataController {
  constructor(private readonly config: ConfigService<AllConfigType>) {}

  private resource() {
    const base = publicBase(this.config);
    return {
      resource: mcpResource(this.config),
      authorization_servers: [base],
      bearer_methods_supported: ['header'],
      resource_name: 'megabrain cortex',
    };
  }

  @Public()
  @Get('oauth-protected-resource')
  protectedResource() {
    return this.resource();
  }

  /** Resource-path variant (RFC 9728, 3.1): `/.well-known/oauth-protected-resource/mcp`. */
  @Public()
  @Get('oauth-protected-resource/mcp')
  protectedResourceForPath() {
    return this.resource();
  }

  @Public()
  @Get('oauth-authorization-server')
  authorizationServer() {
    const base = publicBase(this.config);
    return {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [],
    };
  }
}
