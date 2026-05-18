export function listGreetings(): Array<{ lang: string; example: string }> {
  return [
    { lang: "en", example: "Hello, World!" },
    { lang: "zh", example: "你好, 世界!" },
    { lang: "es", example: "Hola, Mundo!" },
    { lang: "fr", example: "Bonjour, Monde!" },
  ];
}
