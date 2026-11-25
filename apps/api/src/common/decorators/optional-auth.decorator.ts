import { SetMetadata } from "@nestjs/common";

export const IS_OPTIONAL_AUTH_KEY = "dchat:optional-auth";
export const OptionalAuth = (): MethodDecorator & ClassDecorator =>
  SetMetadata(IS_OPTIONAL_AUTH_KEY, true);
