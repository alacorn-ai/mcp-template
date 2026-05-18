import { z } from "zod";

const GREETINGS: Record<string, string> = {
  en: "Hello",
  zh: "你好",
  es: "Hola",
  fr: "Bonjour",
};

const InputSchema = z.object({
  name: z.string().min(1),
  lang: z.enum(["en", "zh", "es", "fr"]).optional(),
});

export function sayHello(rawInput: unknown): { greeting: string; lang: string } {
  const input = InputSchema.parse(rawInput);
  const lang = input.lang ?? (process.env.EXAMPLE_GREETING_LANG as string) ?? "en";
  const prefix = GREETINGS[lang] ?? GREETINGS.en!;
  return { greeting: `${prefix}, ${input.name}!`, lang };
}
