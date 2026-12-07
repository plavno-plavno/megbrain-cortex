import { CommandFactory } from 'nest-commander';
import { AppModule } from './app.module';
import { GlobalData, OperatingMode } from '@utils/types/common';
GlobalData.mode = OperatingMode.COMMAND;

async function bootstrap() {
  await CommandFactory.run(AppModule, ['warn', 'error']);
}
bootstrap()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error(`server failed to start command`, err);
    process.exit(1);
  });
