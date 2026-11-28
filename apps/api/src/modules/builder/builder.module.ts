import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BuilderController } from './builder.controller.js';
import { BUILDER_CLIENT, BuilderService, builderClientFactory } from './builder.service.js';

/** Builder (ADR-0012): admin-only improvement insights. Nothing depends on it. */
@Module({
  controllers: [BuilderController],
  providers: [
    BuilderService,
    { provide: BUILDER_CLIENT, inject: [ConfigService], useFactory: builderClientFactory },
  ],
})
export class BuilderModule {}
