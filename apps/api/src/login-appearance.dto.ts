import { IsBoolean, IsIn, IsInt, IsString, Max, Min, ValidateIf } from 'class-validator';

export const CRIMSON_LOGIN_STYLES = ['trio-reveal', 'ribbon-orbit'] as const;
export const DAWN_LOGIN_STYLES = ['group-static'] as const;
export type CrimsonLoginStyle = typeof CRIMSON_LOGIN_STYLES[number];
export type DawnLoginStyle = typeof DAWN_LOGIN_STYLES[number];
export interface LoginAppearanceSettings {
  revision: number;
  crimsonStyle: CrimsonLoginStyle;
  dawnStyle: DawnLoginStyle;
  miniPosterMotionEnabled: boolean;
}

export class UpdateLoginAppearanceDto {
  @IsInt() @Min(1) @Max(2147483647)
  expectedRevision!: number;

  @IsString() @IsIn(CRIMSON_LOGIN_STYLES)
  crimsonStyle!: CrimsonLoginStyle;

  @IsString() @IsIn(DAWN_LOGIN_STYLES)
  dawnStyle!: DawnLoginStyle;

  @ValidateIf((_dto, value) => value !== undefined) @IsBoolean()
  miniPosterMotionEnabled?: boolean;
}
