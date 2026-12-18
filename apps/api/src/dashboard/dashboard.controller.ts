import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { FindingsService } from '../audit/findings.service';
import { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/guards';

@ApiTags('dashboard')
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly findings: FindingsService) {}

  @Get()
  summary(@CurrentUser() user: AuthenticatedUser) {
    return this.findings.dashboard(user);
  }
}
