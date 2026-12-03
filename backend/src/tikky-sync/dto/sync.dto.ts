import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  KEY_PATTERN,
  MAX_BLOB_LENGTH,
  MAX_PUSH_RECORDS,
} from '../tikky-sync.constants';

export class PushRecordDto {
  @IsString()
  @Matches(KEY_PATTERN, {
    message: 'key must be 1–64 characters of [A-Za-z0-9_-]',
  })
  key!: string;

  /** client clock, UTC milliseconds */
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  rev!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(MAX_BLOB_LENGTH)
  blob!: string;
}

export class SyncDto {
  /** highest seq the client already has; 0 or missing = everything */
  @IsOptional()
  @IsInt()
  @Min(0)
  since?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PUSH_RECORDS)
  @ValidateNested({ each: true })
  @Type(() => PushRecordDto)
  push?: PushRecordDto[];
}
