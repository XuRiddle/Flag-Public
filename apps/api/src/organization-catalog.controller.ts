import { Body, Controller, Get, Header, Inject, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { AppAuthGuard, CurrentUser, RequireSystemDeveloper } from './auth';
import { CreateOrganizationDepartmentDto, CreateOrganizationPositionDto, UpdateOrganizationDepartmentDto, UpdateOrganizationPositionDto } from './organization-catalog.dto';
import { OrganizationCatalogService } from './organization-catalog.service';
import type { AuthUser } from './types';

@Controller('public/organization-catalog')
export class OrganizationCatalogPublicController {
  constructor(@Inject(OrganizationCatalogService) private readonly catalog: OrganizationCatalogService) {}
  @Get() @Header('Cache-Control', 'no-store')
  get() { return this.catalog.getPublicCatalog(); }
}

@Controller('organization/catalog')
@UseGuards(AppAuthGuard)
export class OrganizationCatalogController {
  constructor(@Inject(OrganizationCatalogService) private readonly catalog: OrganizationCatalogService) {}
  @Get() @Header('Cache-Control', 'no-store')
  get() { return this.catalog.getCatalog(); }
}

@Controller('developer/organization-schema')
@UseGuards(AppAuthGuard)
@RequireSystemDeveloper()
export class OrganizationSchemaDeveloperController {
  constructor(@Inject(OrganizationCatalogService) private readonly catalog: OrganizationCatalogService) {}
  @Get() @Header('Cache-Control', 'no-store')
  get() { return this.catalog.getCatalog(); }
  @Post('departments') @Header('Cache-Control', 'no-store')
  createDepartment(@CurrentUser() actor: AuthUser, @Body() dto: CreateOrganizationDepartmentDto) { return this.catalog.createDepartment(actor, dto); }
  @Patch('departments/:id') @Header('Cache-Control', 'no-store')
  updateDepartment(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() dto: UpdateOrganizationDepartmentDto) { return this.catalog.updateDepartment(actor, id, dto); }
  @Post('positions') @Header('Cache-Control', 'no-store')
  createPosition(@CurrentUser() actor: AuthUser, @Body() dto: CreateOrganizationPositionDto) { return this.catalog.createPosition(actor, dto); }
  @Patch('positions/:code') @Header('Cache-Control', 'no-store')
  updatePosition(@CurrentUser() actor: AuthUser, @Param('code') code: string, @Body() dto: UpdateOrganizationPositionDto) { return this.catalog.updatePosition(actor, code, dto); }
}
