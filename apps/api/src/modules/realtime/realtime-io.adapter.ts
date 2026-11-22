import { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { ServerOptions } from 'socket.io';

/**
 * Explicit Socket.IO adapter sharing the exact trusted CORS origin list configured
 * in `AppConfig.corsOrigin` (Express `app.enableCors` does not automatically govern Socket.IO).
 */
export class YamnaSocketIoAdapter extends IoAdapter {
  constructor(
    app: INestApplicationContext,
    private readonly allowedOrigins: string[],
  ) {
    super(app);
  }

  override createIOServer(port: number, options?: ServerOptions): unknown {
    const allowedSet = new Set(this.allowedOrigins);
    const corsOriginValidator = (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      // Allow non-browser / same-origin requests without Origin header (e.g., native clients/tests)
      if (!origin) {
        callback(null, true);
        return;
      }
      if (allowedSet.has('*') || allowedSet.has(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error('CORS_ORIGIN_NOT_ALLOWED'), false);
    };

    const merged: Partial<ServerOptions> = {
      ...options,
      cors: {
        origin: corsOriginValidator,
        credentials: true,
        methods: ['GET', 'POST'],
      },
      // Enforce the exact same Origin policy on direct WebSocket upgrades (CSWSH defense)
      allowRequest: (req, callback) => {
        const origin = req.headers.origin;
        if (!origin || allowedSet.has('*') || allowedSet.has(origin)) {
          callback(null, true);
          return;
        }
        callback('CORS_ORIGIN_NOT_ALLOWED', false);
      },
      transports: ['websocket', 'polling'],
      pingInterval: 25_000,
      pingTimeout: 20_000,
    };
    return super.createIOServer(port, merged as ServerOptions);
  }
}
