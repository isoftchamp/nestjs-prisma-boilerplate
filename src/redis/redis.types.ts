import { type Cluster as IORedisCluster, type Redis } from 'ioredis';

export type BullRedisConnection = IORedisCluster | { url: string };
export type SessionRedisClient = Redis | IORedisCluster;
