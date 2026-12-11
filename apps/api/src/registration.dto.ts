import { COLLEGES, type College } from './volunteer-policy';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsDefined, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { DUTY_GROUPS, type DutyGroup } from './organization-policy';
import { REGISTRATION_CATEGORIES, REGISTRATION_MEMBER_TYPES, REGISTRATION_POSITIONS, type RegistrationCategory, type RegistrationPosition } from './registration-policy';
import type { MemberType } from './types';
import { PersonalInfoDto } from './personal-info.dto';

const Trim = () => Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value);

export class RegistrationProfileDto extends PersonalInfoDto {
  @IsIn(COLLEGES, { message: '请选择书院' }) college!: College;
  @Trim() @IsString() @MinLength(1) @MaxLength(80) displayName!: string;
  @IsIn(REGISTRATION_MEMBER_TYPES) memberType!: MemberType;
  @IsOptional() @IsIn(DUTY_GROUPS) dutyGroup?: DutyGroup | null;
  @IsOptional() @IsUUID() primaryDepartmentId?: string | null;
  @IsOptional() @Trim() @IsString() @MaxLength(30) gradeLabel?: string;
  @IsArray() @ArrayMaxSize(100) @ArrayUnique() @IsString({ each: true }) @MinLength(1, { each: true }) @MaxLength(40, { each: true })
  positionCodes!: RegistrationPosition[];
  @IsOptional() @Trim() @IsString() @MaxLength(200) organizationNote?: string;
  @IsOptional() @Trim() @IsString() @MaxLength(500) notes?: string;
}

export class SubmitRegistrationDto extends RegistrationProfileDto {
  @Trim() @IsString() @Matches(/^[0-9]{6,30}$/, { message: '学号应为 6–30 位数字，将作为登录账号' }) studentNo!: string;
  @IsString() @MinLength(8) @MaxLength(100) password!: string;
}

export class RegistrationCredentialsDto {
  @Trim() @IsString() @Matches(/^[0-9]{6,30}$/) studentNo!: string;
  @IsString() @MinLength(6) @MaxLength(100) password!: string;
}

export class ReviseRegistrationDto extends RegistrationCredentialsDto {
  @IsInt() @Min(1) expectedRevision!: number;
  @IsDefined() @ValidateNested() @Type(() => RegistrationProfileDto) profile!: RegistrationProfileDto;
  @IsOptional() @IsString() @MinLength(8) @MaxLength(100) newPassword?: string;
}

export class ApprovedRegistrationProfileDto extends RegistrationProfileDto {
  @IsIn(['member', 'admin']) role!: 'member' | 'admin';
  @IsOptional() @IsUUID() squadronId?: string | null;
  @IsOptional() @IsUUID() squadId?: string | null;
  @IsArray() @ArrayMaxSize(20) @ArrayUnique() @IsUUID('4', { each: true }) captainSquadIds!: string[];
}

export class ReviewRegistrationDto {
  @IsIn(['APPROVED', 'REJECTED']) decision!: 'APPROVED' | 'REJECTED';
  @IsInt() @Min(1) expectedRevision!: number;
  @Trim() @IsString() @MaxLength(500) note!: string;
  @ValidateIf((dto: ReviewRegistrationDto) => dto.decision === 'APPROVED')
  @IsDefined() @ValidateNested() @Type(() => ApprovedRegistrationProfileDto) profile!: ApprovedRegistrationProfileDto;
}

export class RegistrationListDto {
  @IsOptional() @IsIn(['PENDING', 'REJECTED', 'APPROVED', 'ALL']) status?: string;
  @IsOptional() @Trim() @IsString() @MaxLength(80) search?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) page = 1;
}

export class RegistrationSettingsDto {
  @ValidateIf((_object, value) => value !== undefined) @IsBoolean() isOpen?: boolean;
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray() @ArrayMaxSize(REGISTRATION_CATEGORIES.length) @ArrayUnique() @IsIn(REGISTRATION_CATEGORIES, { each: true })
  allowedCategories?: RegistrationCategory[];
}

export class ResetRegistrationPasswordDto {
  @IsInt() @Min(1) expectedRevision!: number;
}
