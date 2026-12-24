import { type INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { timingSafeEqual } from 'crypto';
import { type NextFunction, type Request, type Response } from 'express';

import { AuthMode } from '@/config/auth-mode.js';
import { type Configuration, configuration } from '@/config/configuration.js';
import { CSRF_HEADER_NAME } from '@/domain/auth/auth.constants.js';

function normalizeSwaggerPath(swaggerPath: string): string {
  const normalizedPath = swaggerPath.startsWith('/') ? swaggerPath : `/${swaggerPath}`;

  if (normalizedPath.length > 1 && normalizedPath.endsWith('/')) {
    return normalizedPath.slice(0, -1);
  }

  return normalizedPath;
}

function sendUnauthorized(res: Response) {
  res.setHeader('WWW-Authenticate', 'Basic realm="Swagger Docs"');

  return res.status(401).send('Authentication required');
}

function createSwaggerAuthMiddleware(username: string, password: string) {
  const expectedCredentials = Buffer.from(`${username}:${password}`);

  return (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith('Basic ')) {
      return sendUnauthorized(res);
    }

    const providedCredentials = Buffer.from(authHeader.slice(6), 'base64');

    if (
      providedCredentials.length !== expectedCredentials.length ||
      !timingSafeEqual(providedCredentials, expectedCredentials)
    ) {
      return sendUnauthorized(res);
    }

    return next();
  };
}

export function setupSwagger(app: INestApplication) {
  const fullConfig = app.get<Configuration>(configuration.KEY);
  const config = fullConfig.swagger;
  const authConfig = fullConfig.auth;
  const swaggerPath = normalizeSwaggerPath(config.endpoint);
  const { title, description, version, favicon } = config;
  const { username: swaggerBasicAuthUser, password: swaggerBasicAuthPassword } = config.basicAuth;

  if (
    (swaggerBasicAuthUser && !swaggerBasicAuthPassword) ||
    (!swaggerBasicAuthUser && swaggerBasicAuthPassword)
  ) {
    throw new Error(
      'Swagger basic auth requires both SWAGGER_BASIC_AUTH_USER and SWAGGER_BASIC_AUTH_PASSWORD',
    );
  }

  if (swaggerBasicAuthUser && swaggerBasicAuthPassword) {
    const swaggerAuthMiddleware = createSwaggerAuthMiddleware(
      swaggerBasicAuthUser,
      swaggerBasicAuthPassword,
    );

    app.use(swaggerPath, swaggerAuthMiddleware);
    app.use(`${swaggerPath}-json`, swaggerAuthMiddleware);
  }

  const builder = new DocumentBuilder()
    .setTitle(title)
    .setDescription(description)
    .setVersion(version);

  if (authConfig.mode === AuthMode.Cookie) {
    builder
      .addCookieAuth(authConfig.session.cookieName)
      .addApiKey({ type: 'apiKey', in: 'header', name: CSRF_HEADER_NAME }, 'csrf');
  } else {
    builder.addBearerAuth();
  }

  const documentConfig = builder.build();

  const document = SwaggerModule.createDocument(app, documentConfig);

  SwaggerModule.setup(swaggerPath, app, document, {
    customCss: `.topbar-wrapper { content:url('${favicon}'); height:100px; }`,
    customSiteTitle: title,
    customfavIcon: favicon,
  });
}
