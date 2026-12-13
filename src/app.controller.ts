import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  /** Яка версія бекенду зараз працює (задається під час збірки Docker-образу) */
  @Get('version')
  getVersion() {
    return {
      service: 'api',
      version: process.env.APP_VERSION || 'dev',
      commit: process.env.APP_COMMIT || null,
      builtAt: process.env.APP_BUILT_AT || null,
    };
  }
}
