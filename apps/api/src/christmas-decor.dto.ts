import { IsBoolean, IsIn, IsInt, IsObject, Max, Min, ValidateIf } from 'class-validator';

export const DECOR_FESTIVALS = ['christmas', 'spring-festival'] as const;
export type DecorFestival = typeof DECOR_FESTIVALS[number];

export interface DecorProfile {
  headerEnabled: boolean;
  footerEnabled: boolean;
  overlayEnabled: boolean;
  snowmenEnabled: boolean;
  trimScale: number;
  density: number;
  speed: number;
  lightsEnabled: boolean;
}

export interface ChristmasDecorSettings extends DecorProfile {
  revision: number;
  festival: DecorFestival;
}

export interface DecorProfileSettings {
  revision: number;
  festival: DecorFestival;
  profiles: Record<DecorFestival, DecorProfile>;
}

export class UpdateDecorProfilesDto {
  @IsInt() @Min(1) @Max(2147483647)
  expectedRevision!: number;

  @IsIn(DECOR_FESTIVALS)
  festival!: DecorFestival;

  // A switch-only request omits the profiles. The service validates both profiles together.
  @ValidateIf((_settings, value) => value !== undefined)
  @IsObject()
  profiles?: DecorProfileSettings['profiles'];
}

export class UpdateChristmasDecorDto {
  @IsInt() @Min(1) @Max(2147483647)
  expectedRevision!: number;

  @ValidateIf((_settings, value) => value !== undefined)
  @IsIn(DECOR_FESTIVALS)
  festival?: DecorFestival;

  @IsBoolean()
  headerEnabled!: boolean;

  @IsBoolean()
  footerEnabled!: boolean;

  @IsBoolean()
  overlayEnabled!: boolean;

  @ValidateIf((_settings, value) => value !== undefined)
  @IsBoolean()
  snowmenEnabled?: boolean;

  @IsInt() @Min(70) @Max(130)
  trimScale!: number;

  @IsInt() @Min(10) @Max(100)
  density!: number;

  @IsInt() @Min(20) @Max(200)
  speed!: number;

  @IsBoolean()
  lightsEnabled!: boolean;
}
