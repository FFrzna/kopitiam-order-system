const { pool, initDatabase } = require('./db');
const { createApp } = require('./app');

const PORT = Number(process.env.PORT) || 3000;

async function start() {
  try {
    await initDatabase();
    const app = createApp(pool);
    const server = app.listen(PORT, () => {
      console.log(`Kopitiam Quick-Order backend listening on port ${PORT}`);
    });

    const shutdown = async (signal) => {
      console.log(`Received ${signal}, shutting down gracefully...`);
      server.close(async () => {
        await pool.end().catch(() => {});
        process.exit(0);
      });
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (error) {
    console.error('FATAL: Failed to initialize backend:', error);
    process.exit(1);
  }
}

start();
