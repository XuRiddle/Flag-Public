import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { ORGANIZATION_GRANT_SCOPE_TYPES, type OrganizationGrantScope } from './organization-catalog.types';

class OrganizationSchemaRevisionDto {
  @IsInt() @Min(1) @Max(2147483647)
  expectedRevision!: number;
}
export class CreateOrganizationDepartmentDto extends OrganizationSchemaRevisionDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
  @ValidateIf((_o, value) => value !== undefined && value !== null) @IsUUID() parentId?: string | null;
  @ValidateIf((_o, value) => value !== undefined) @IsString() @MaxLength(500) description?: string;
  @ValidateIf((_o, value) => value !== undefined) @IsInt() @Min(-100000) @Max(100000) sortOrder?: number;
  @ValidateIf((_o, value) => value !== undefined) @IsBoolean() isActive?: boolean;
}
export class UpdateOrganizationDepartmentDto extends OrganizationSchemaRevisionDto {
  @ValidateIf((_o, value) => value !== undefined) @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @ValidateIf((_o, value) => value !== undefined && value !== null) @IsUUID() parentId?: string | null;
  @ValidateIf((_o, value) => value !== undefined) @IsString() @MaxLength(500) description?: string;
  @ValidateIf((_o, value) => value !== undefined) @IsInt() @Min(-100000) @Max(100000) sortOrder?: number;
  @ValidateIf((_o, value) => value !== undefined) @IsBoolean() isActive?: boolean;
}
export class OrganizationPositionGrantDto {
  @IsString() @MinLength(1) @MaxLength(100) capabilityCode!: string;
  @IsString() @IsIn(ORGANIZATION_GRANT_SCOPE_TYPES) scopeType!: OrganizationGrantScope;
}
export class CreateOrganizationPositionDto extends OrganizationSchemaRevisionDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
  @IsUUID() departmentId!: string;
  @ValidateIf((_o, value) => value !== undefined) @IsString() @MaxLength(500) description?: string;
  @ValidateIf((_o, value) => value !== undefined) @IsInt() @Min(-100000) @Max(100000) sortOrder?: number;
  @ValidateIf((_o, value) => value !== undefined) @IsBoolean() isActive?: boolean;
  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => OrganizationPositionGrantDto)
  grants!: OrganizationPositionGrantDto[];
}
export class UpdateOrganizationPositionDto extends OrganizationSchemaRevisionDto {
  @ValidateIf((_o, value) => value !== undefined) @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @ValidateIf((_o, value) => value !== undefined) @IsUUID() departmentId?: string;
  @ValidateIf((_o, value) => value !== undefined) @IsString() @MaxLength(500) description?: string;
  @ValidateIf((_o, value) => value !== undefined) @IsInt() @Min(-100000) @Max(100000) sortOrder?: number;
  @ValidateIf((_o, value) => value !== undefined) @IsBoolean() isActive?: boolean;
  @ValidateIf((_o, value) => value !== undefined) @IsBoolean() endAppointments?: boolean;
  @ValidateIf((_o, value) => value !== undefined) @IsArray() @ArrayMaxSize(200)
  @ValidateNested({ each: true }) @Type(() => OrganizationPositionGrantDto)
  grants?: OrganizationPositionGrantDto[];
}
