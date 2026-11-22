import 'reflect-metadata';
import { createYamnaApp } from './app.factory';

async function bootstrap() {
  const { app, config } = await createYamnaApp();
  app.enableShutdownHooks();
  await app.listen(config.port);
  console.log(
    `[YAMNA API] Running on http://localhost:${config.port}/api/v1 (env=${config.nodeEnv}, db=${config.databaseDriver}, verification=${config.authVerificationMode})`,
  );
}

bootstrap().catch((err) => {
  console.error('[YAMNA API] Fatal startup error:', err);
  process.exit(1);
});
