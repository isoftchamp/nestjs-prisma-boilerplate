import KeyvRedis, { createCluster } from '@keyv/redis';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  Inject,
  Injectable,
  Logger,
  type LoggerService,
  OnApplicationShutdown,
} from '@nestjs/common';
import type { Cache } from 'cache-manager';
import { Cluster as IORedisCluster, Redis } from 'ioredis';
import Keyv from 'keyv';

import { type Configuration, configuration } from '@/config/configuration.js';
import { CacheMode, RedisMode } from '@/config/environment.js';

import { type BullRedisConnection, type SessionRedisClient } from './redis.types.js';

@Injectable()
export class RedisResourcesService implements OnApplicationShutdown {
  readonly cacheStore?: Keyv;
  readonly bullConnection: BullRedisConnection;

  private readonly bullCluster?: IORedisCluster;
  private readonly redisMode: RedisMode;
  private readonly redisUrl: string;
  private sessionClient?: SessionRedisClient;

  constructor(@Inject(configuration.KEY) config: Configuration) {
    const { app, cache, redis } = config;
    const { mode: redisMode, url } = redis;
    this.redisMode = redisMode;
    this.redisUrl = url;

    if (cache.mode === CacheMode.Redis) {
      const prefix = `{${app.name}}:${app.environment}`;
      const redisAdapter =
        redisMode === RedisMode.Single
          ? new KeyvRedis(url, { namespace: prefix })
          : new KeyvRedis(this.createCacheCluster(url), { namespace: prefix });

      this.cacheStore = new Keyv({
        store: redisAdapter,
        ttl: cache.ttl,
      });
      this.cacheStore.on('error', (error) => Logger.error(error, undefined, 'Cache'));
    }

    if (redisMode === RedisMode.Cluster) {
      this.bullCluster = this.createBullCluster(url);
      this.bullConnection = this.bullCluster;
    } else {
      this.bullConnection = { url };
    }
  }

  getSessionClient(): SessionRedisClient {
    if (this.sessionClient) {
      return this.sessionClient;
    }

    if (this.redisMode === RedisMode.Cluster) {
      this.sessionClient = this.createSessionCluster(this.redisUrl);
      return this.sessionClient;
    }

    const client = new Redis(this.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      commandTimeout: 3000,
    });
    client.on('error', (error) => Logger.error(error, undefined, 'SessionRedis'));
    this.sessionClient = client;
    return this.sessionClient;
  }

  async onApplicationShutdown() {
    if (this.sessionClient && this.sessionClient.status !== 'end') {
      await this.sessionClient.quit();
    }
    if (this.bullCluster && this.bullCluster.status !== 'end') {
      await this.bullCluster.quit();
    }
  }

  private createCacheCluster(url: string) {
    const discoveryUrl = new URL(url);
    const cluster = createCluster({
      rootNodes: [{ url }],
      useReplicas: true,
      defaults: {
        username: discoveryUrl.username ? decodeURIComponent(discoveryUrl.username) : undefined,
        password: discoveryUrl.password ? decodeURIComponent(discoveryUrl.password) : undefined,
        socket: discoveryUrl.protocol === 'rediss:' ? { tls: true } : undefined,
      },
    });
    cluster.on('error', (error) => Logger.error(error, undefined, 'RedisCluster'));
    return cluster;
  }

  private createSessionCluster(url: string) {
    const discoveryUrl = new URL(url);
    const cluster = new IORedisCluster(
      [{ host: discoveryUrl.hostname, port: +(discoveryUrl.port || 6379) }],
      {
        redisOptions: {
          username: discoveryUrl.username ? decodeURIComponent(discoveryUrl.username) : undefined,
          password: discoveryUrl.password ? decodeURIComponent(discoveryUrl.password) : undefined,
          tls: discoveryUrl.protocol === 'rediss:' ? {} : undefined,
          maxRetriesPerRequest: 2,
          commandTimeout: 3000,
        },
      },
    );
    cluster.on('error', (error) => Logger.error(error, undefined, 'SessionRedisCluster'));
    return cluster;
  }

  private createBullCluster(url: string) {
    const discoveryUrl = new URL(url);
    const cluster = new IORedisCluster(
      [{ host: discoveryUrl.hostname, port: +(discoveryUrl.port || 6379) }],
      {
        redisOptions: {
          username: discoveryUrl.username ? decodeURIComponent(discoveryUrl.username) : undefined,
          password: discoveryUrl.password ? decodeURIComponent(discoveryUrl.password) : undefined,
          tls: discoveryUrl.protocol === 'rediss:' ? {} : undefined,
          maxRetriesPerRequest: null,
        },
      },
    );
    cluster.on('error', (error) => Logger.error(error, undefined, 'BullRedisCluster'));
    return cluster;
  }
}

@Injectable()
export class RuntimeLifecycleService implements OnApplicationShutdown {
  private logger?: LoggerService;

  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  setLogger(logger: LoggerService) {
    this.logger = logger;
  }

  async onApplicationShutdown() {
    await this.cache.disconnect();
    const logger = this.logger as
      (LoggerService & { getWinstonLogger?: () => { close: () => void } }) | undefined;
    logger?.getWinstonLogger?.().close();
  }
}
