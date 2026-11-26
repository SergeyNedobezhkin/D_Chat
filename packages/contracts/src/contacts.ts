import type { UserRole } from "./common.js";

export interface DirectoryUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  roles: UserRole[];
  status: "ACTIVE";
  lastSeenAt: string | null;
}

export interface ContactView extends DirectoryUser {
  isContact: true;
}

export interface ListContactsQuery {
  q?: string;
  limit?: number;
}

export interface ListContactsResponse {
  contacts: ContactView[];
}

export interface AddContactRequest {
  userId: string;
}

export interface AddContactResponse {
  contact: ContactView;
}

export interface RemoveContactResponse {
  removed: true;
}

export interface SearchUsersQuery {
  q?: string;
  limit?: number;
}

export interface SearchUsersResponse {
  users: DirectoryUser[];
  cursor: null;
}
