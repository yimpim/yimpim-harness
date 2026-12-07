/**
 * A reply that means "there is nothing to do" ("None", "Nothing", "No", "skip", "never mind"), said at the prompt that asks what to do. It is not a task: run as one it uses a model and leaves
 * a History entry called "None".
 */
export const isNothingReply = (text: string): boolean => /^(none|nothing|no|nope|nah|skip|cancel|never ?mind|n\/a|-)[.!]?$/i.test(text.trim());
