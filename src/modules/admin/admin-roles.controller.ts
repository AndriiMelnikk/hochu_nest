import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminRolesService } from './admin-roles.service';
import { CreateRoleDto, UpdateRoleDto } from './dto/role.dto';
import { AdminGuard } from './guards/admin.guard';
import { RequirePermission } from './decorators/require-permission.decorator';
import { ParseObjectIdPipe } from '../../common/pipes/parse-objectid.pipe';

@ApiTags('Admin')
@Controller('admin/roles')
@UseGuards(AdminGuard)
@ApiBearerAuth()
export class AdminRolesController {
  constructor(private readonly roles: AdminRolesService) {}

  /** Список потрібен і для вкладки «Команда» (вибір ролі), тому доступний обом правам. */
  @Get()
  @RequirePermission(['roles.manage', 'staff.manage'])
  @ApiOperation({ summary: 'List roles with permissions and staff count' })
  list() {
    return this.roles.list();
  }

  @Post()
  @RequirePermission('roles.manage')
  @ApiOperation({ summary: 'Create role' })
  create(@Body() dto: CreateRoleDto) {
    return this.roles.create(dto);
  }

  @Patch(':id')
  @RequirePermission('roles.manage')
  @ApiOperation({ summary: 'Update role name / description / permissions' })
  update(@Param('id', ParseObjectIdPipe) id: string, @Body() dto: UpdateRoleDto) {
    return this.roles.update(id, dto);
  }

  @Delete(':id')
  @RequirePermission('roles.manage')
  @ApiOperation({ summary: 'Delete role without staff' })
  remove(@Param('id', ParseObjectIdPipe) id: string) {
    return this.roles.remove(id);
  }
}
