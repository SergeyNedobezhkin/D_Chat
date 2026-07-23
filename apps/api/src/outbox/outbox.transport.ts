import type {
  DomainEventType,
  TypedDomainEvent,
} from "@d-chat/contracts";

export interface OutboxTransport {
  publish(event: TypedDomainEvent<DomainEventType>): Promise<void>;
}
