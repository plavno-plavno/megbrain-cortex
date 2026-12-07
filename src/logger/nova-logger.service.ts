import { HttpService } from '@nestjs/axios';
import { ConsoleLogger, Injectable, LogLevel } from '@nestjs/common';
import { catchError, map } from 'rxjs/operators';
import { AxiosError } from 'axios';
import { lastValueFrom } from 'rxjs';
import { ConfigService } from '@nestjs/config';

@Injectable() // Ensures Singleton Scope
export class NovaLogger extends ConsoleLogger {
  private readonly grafanaEnabled: boolean;
  private readonly grafanaUrl: string;
  private readonly appName: string;

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {
    super();
    this.setLogLevels(['verbose']);
    this.grafanaEnabled =
      (
        this.configService.get<string>('GRAFANA_ENABLED', { infer: true }) ||
        'false'
      ).toLowerCase() === 'true';
    this.grafanaUrl =
      this.configService.get<string>('GRAFANA_URL', { infer: true }) || '';
    this.appName =
      this.configService.get<string>('APP_NAME', { infer: true }) || 'nova-api';
  }

  /**
   * Logs a message with variable arguments.
   * @param args Multiple arguments similar to console.log.
   */
  log(...args: any[]): void {
    const { message, trace } = this.extractMessageAndTrace(args);
    const formattedMessage = this.formatMessage(message, trace);
    const coloredMsg = this.colorize(formattedMessage, 'log');
    super.log(coloredMsg);
    void this.sendLogToGrafana(formattedMessage, 'log');
  }

  /**
   * Logs an error with variable arguments.
   * @param args Multiple arguments similar to console.error.
   */
  error(...args: any[]): void {
    const { message, trace } = this.extractMessageAndTrace(args);
    const formattedMessage = this.formatMessage(message, trace);
    const coloredMsg = this.colorize(formattedMessage, 'error');
    super.error(coloredMsg);
    void this.sendLogToGrafana(formattedMessage, 'error');
  }

  /**
   * Logs a warning with variable arguments.
   * @param args Multiple arguments similar to console.warn.
   */
  warn(...args: any[]): void {
    const { message, trace } = this.extractMessageAndTrace(args);
    const formattedMessage = this.formatMessage(message, trace);
    const coloredMsg = this.colorize(formattedMessage, 'warn');
    super.warn(coloredMsg);
    void this.sendLogToGrafana(formattedMessage, 'warn');
  }

  /**
   * Logs a debug message with variable arguments.
   * @param args Multiple arguments similar to console.debug.
   */
  debug(...args: any[]): void {
    const { message, trace } = this.extractMessageAndTrace(args);
    const formattedMessage = this.formatMessage(message, trace);
    const coloredMsg = this.colorize(formattedMessage, 'debug');
    super.debug(coloredMsg);
    void this.sendLogToGrafana(formattedMessage, 'debug');
  }

  /**
   * Logs a verbose message with variable arguments.
   * @param args Multiple arguments similar to console.debug.
   */
  verbose(...args: any[]): void {
    const { message, trace } = this.extractMessageAndTrace(args);
    const formattedMessage = this.formatMessage(message, trace);
    const coloredMsg = this.colorize(formattedMessage, 'verbose');
    super.verbose(coloredMsg);
    void this.sendLogToGrafana(formattedMessage, 'verbose');
  }

  /**
   * Logs a fatal error with variable arguments.
   * @param args Multiple arguments; if an Error is passed, its stack is included.
   */
  fatal(...args: any[]): void {
    const { message, trace } = this.extractMessageAndTrace(args);
    const formattedMessage = this.formatMessage(message, trace);
    const coloredMsg = this.colorize(formattedMessage, 'fatal');
    // Using error logging for fatal messages since ConsoleLogger doesn't have a dedicated fatal level.
    super.error(coloredMsg);
    void this.sendLogToGrafana(formattedMessage, 'fatal');
  }

  /**
   * Extracts a combined message string and an optional trace from the provided arguments.
   * If any argument is an instance of Error, its message is appended and its stack is used as trace.
   * @param args The arguments passed to a log method.
   * @returns An object containing a combined message and optional trace.
   */
  private extractMessageAndTrace(args: any[]): {
    message: string;
    trace?: string;
  } {
    let trace: string | undefined = undefined;
    const messages = args.map((arg) => {
      if (arg instanceof Error) {
        // If an Error is encountered, extract its message and stack.
        if (!trace && arg.stack) {
          trace = arg.stack;
        }
        return arg.message;
      }
      return typeof arg === 'object' ? JSON.stringify(arg) : arg;
    });
    return { message: messages.join(' '), trace };
  }

  /**
   * Formats the log message by including timestamp, log level, context, message, and optional trace.
   * @param message The log message.
   * @param trace Optional stack trace for errors.
   * @returns Formatted log message.
   */
  public formatMessage(message: string, trace?: string): string {
    const timestamp = new Date().toISOString();
    const context = this.context ? `[${this.context}]` : '';
    const traceInfo = trace ? `\n Stack Trace: ${trace}` : '';
    return `[${timestamp}] ${context} - ${message}${traceInfo}`;
  }

  /**
   * Sends the log message to Grafana's Loki if enabled.
   * @param message The formatted log message.
   * @param level The log level.
   */
  private async sendLogToGrafana(
    message: string,
    level: LogLevel,
  ): Promise<void> {
    if (!this.grafanaEnabled) {
      return;
    }
    const payload = {
      streams: [
        {
          stream: {
            app: this.appName,
            level: level,
          },
          values: [[this.getLokiTimestamp(), message]],
        },
      ],
    };
    try {
      await lastValueFrom(
        this.httpService
          .post(`${this.grafanaUrl}/loki/api/v1/push`, payload)
          .pipe(
            map((res) => res.data),
            catchError((error: AxiosError) => {
              const errorMsg = error.response
                ? `Grafana response error: ${error.response.status} - ${error.response.statusText}`
                : `Grafana request error: ${error.message}`;
              // Log the error using the base logger to avoid circular dependencies.
              super.error(`Failed to send log to Grafana: ${errorMsg}`);
              return []; // Swallow the error.
            }),
          ),
      );
    } catch (err) {
      super.error(`Unexpected error sending log to Grafana: ${err}`);
    }
  }

  /**
   * Generates a Loki-compatible timestamp in nanoseconds.
   * @returns Timestamp string in nanoseconds.
   */
  private getLokiTimestamp(): string {
    return `${Date.now()}000000`; // Convert milliseconds to nanoseconds.
  }
}
