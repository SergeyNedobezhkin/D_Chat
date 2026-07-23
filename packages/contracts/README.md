# @d-chat/contracts

Dependency-free TypeScript contracts shared by the D_Chat PWA, API, realtime
clients, and CRM integration workers.

Event names are versioned. Existing payloads must remain backward compatible;
breaking changes require a new event name such as
`chat.message.created.v2`.
