// Guard refusals: a readable code + message the API returns (and Ava sees in chat).

export class GuardError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = "GuardError";
  }
}
