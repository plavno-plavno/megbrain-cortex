import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ModulesRunning } from './app.module';

export default function swaggerSetup(app) {
  const options = new DocumentBuilder()
    .setTitle('meridian0 Cortex API')
    .setDescription('API docs')
    .setVersion('1.1')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, options);
  SwaggerModule.setup('docs', app, document);

  const documentsRunningModules = function (items: string[]) {
    return SwaggerModule.createDocument(app, options, {
      include: ModulesRunning.filter((module) => items.includes(module.name)),
    });
  };

  const buildModulesRoutes = function (map: Map<string, string[]>) {
    for (const [path, modules] of map) {
      SwaggerModule.setup(
        'docs/' + path,
        app,
        documentsRunningModules(modules),
      );
    }
  };

  const iterableModulesMap = new Map([
    ['AIDoc', ['AIDocModule']],
    ['AIChatHistory', ['AIChatHistoryModule']],
    ['AiLLMs', ['AiLLMsModule']],
    ['Departments', ['DepartmentsModule']],
    ['Auth', ['AuthModule']],
    ['Calendar', ['CalendarModule']],
    ['Cart', ['CartModule']],
    ['Category', ['CategoryModule']],
    ['Departments', ['DepartmentsModule']],
  ]);

  buildModulesRoutes(iterableModulesMap);
}
