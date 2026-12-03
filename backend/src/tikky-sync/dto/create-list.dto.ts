import { IsString, Matches } from 'class-validator';
import { TOKEN_HASH_PATTERN } from '../tikky-sync.constants';

export class CreateListDto {
  /** sha256 (hex) of the list token; the token itself never reaches the server */
  @IsString()
  @Matches(TOKEN_HASH_PATTERN, {
    message: 'tokenHash must be 64 hex characters',
  })
  tokenHash!: string;
}
