// Something that stopped a step, told in words for the person who wrote it.
export class StepError extends Error {
  constructor(message) { super(message); this.name = 'StepError'; }
}
