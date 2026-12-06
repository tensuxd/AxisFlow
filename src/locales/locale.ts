import { createContext, useContext } from "react";
import { en } from "./en";
import { ru } from "./ru";
import { uk } from "./uk";

export const languages = { ru: "Русский", uk: "Українська", en: "English" };
export type Language = keyof typeof languages;
export const messages = { ru, uk, en };
export const numberLocales = { ru: "ru-RU", uk: "uk-UA", en: "en-US" };
export const LanguageContext = createContext<Language>("ru");

export function useLocale() {
  const language = useContext(LanguageContext);
  return { language, locale: numberLocales[language], text: messages[language] };
}
