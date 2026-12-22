import { PERMISSIONS, type Permission } from '@nestjs-fastify-nx/shared';

export const API_KEY_SCOPES: readonly Permission[] = [PERMISSIONS.FEATURE_FLAG_READ];
