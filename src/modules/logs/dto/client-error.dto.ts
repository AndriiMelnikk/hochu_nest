import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export const CLIENT_ERROR_KINDS = ['error', 'unhandledrejection', 'react'] as const;

/** Помилка JavaScript, яку надсилає браузер. */
export class ClientErrorDto {
  @IsString()
  @MaxLength(1000)
  message: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  stack?: string;

  @IsString()
  @MaxLength(300)
  page: string;

  @IsIn(CLIENT_ERROR_KINDS)
  kind: (typeof CLIENT_ERROR_KINDS)[number];

  /** `digest` помилки Next.js: за ним її можна знайти в логах сервера сайту. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  digest?: string;
}
