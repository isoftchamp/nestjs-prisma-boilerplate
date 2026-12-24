import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString } from 'class-validator';

import { CreateUserDto, UserDto } from './user.dto.js';

export class LoginDto extends PickType(CreateUserDto, ['email', 'password']) {}

export class LoginSuccessDto {
  @IsOptional()
  @IsString()
  @ApiPropertyOptional({ description: 'JWT token (present in jwt auth mode)' })
  token?: string;

  @IsOptional()
  @ApiPropertyOptional({
    type: UserDto,
    description: 'Authenticated user (present in cookie mode)',
  })
  user?: UserDto;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({ description: 'CSRF token for mutating requests (present in cookie mode)' })
  csrfToken?: string;
}

export class AuthMeResDto {
  @ApiProperty({ type: UserDto })
  user!: UserDto;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({ description: 'CSRF token for mutating requests (present in cookie mode)' })
  csrfToken?: string;
}

export class LogoutResDto {
  @IsBoolean()
  @ApiProperty({ example: true })
  ok!: boolean;
}
