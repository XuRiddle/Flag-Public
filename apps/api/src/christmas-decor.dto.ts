import { IsBoolean, IsInt, Max, Min, ValidateIf } from 'class-validator';

export interface ChristmasDecorSettings {
  revision: number;
  headerEnabled: boolean;
  footerEnabled: boolean;
  overlayEnabled: boolean;
  snowmenEnabled: boolean;
  trimScale: number;
  density: number;
  speed: number;
  lightsEnabled: boolean;
}

export class UpdateChristmasDecorDto {
  @IsInt() @Min(1) @Max(2147483647)
  expectedRevision!: number;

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
