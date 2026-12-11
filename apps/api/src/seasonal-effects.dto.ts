import { IsBoolean, IsIn, IsInt, Max, Min } from 'class-validator';

export const SEASONAL_EFFECTS = ['snow', 'ginkgo', 'maple'] as const;
export type SeasonalEffect = typeof SEASONAL_EFFECTS[number];
export interface SeasonalEffectSettings {
  revision: number;
  enabled: boolean;
  effect: SeasonalEffect;
  density: number;
  speed: number;
  size: number;
  opacity: number;
  wind: number;
}

export class UpdateSeasonalEffectsDto {
  @IsInt() @Min(1) @Max(2147483647)
  expectedRevision!: number;

  @IsBoolean()
  enabled!: boolean;

  @IsIn(SEASONAL_EFFECTS)
  effect!: SeasonalEffect;

  @IsInt() @Min(10) @Max(100)
  density!: number;

  @IsInt() @Min(20) @Max(200)
  speed!: number;

  @IsInt() @Min(50) @Max(180)
  size!: number;

  @IsInt() @Min(10) @Max(100)
  opacity!: number;

  @IsInt() @Min(-100) @Max(100)
  wind!: number;
}
