import { GoogleController, GitHubController } from "./oauth.controller";
import { OAuthService } from "./oauth.service";
import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtModule } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";

import { AdminUsersController } from "./admin-users.controller";
import { AdminUsersService } from "./admin-users.service";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { InvitationController } from "./invitation.controller";
import { InvitationService } from "./invitation.service";
import { JwtStrategy } from "./jwt.strategy";
import { ProfileController } from "./profile.controller";
import { RegistrationService } from "./registration.service";
import { VerificationMailService } from "./verification-mail.service";

import { RecoveryController } from "./recovery.controller";
import { RecoveryService } from "./recovery.service";

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: "jwt" }),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>("JWT_ACCESS_SECRET"),
        signOptions: {
          issuer: config.getOrThrow<string>("JWT_ISSUER"),
          audience: config.getOrThrow<string>("JWT_AUDIENCE"),
          algorithm: "HS256",
        },
      }),
    }),
  ],
  controllers: [
    RecoveryController,
    GoogleController,
    GitHubController,
    AuthController,
    ProfileController,
    InvitationController,
    AdminUsersController,
  ],
  providers: [
    RecoveryService,
    OAuthService,
    AdminUsersService,
    AuthService,
    RegistrationService,
    InvitationService,
    VerificationMailService,
    JwtStrategy,
  ],
  exports: [JwtModule, AuthService],
})
export class AuthModule {}
