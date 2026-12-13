import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import en from "./locales/en.json";
import id from "./locales/id.json";

export const LANGUAGE_STORAGE_KEY = "rya.lang";
export type SupportedLanguage = "id" | "en";

function readInitialLanguage(): SupportedLanguage {
  if (typeof window === "undefined") {
    return "id";
  }
  const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
  return stored === "en" ? "en" : "id";
}

void i18n.use(initReactI18next).init({
  resources: {
    id: { translation: id },
    en: { translation: en },
  },
  lng: readInitialLanguage(),
  fallbackLng: "id",
  interpolation: {
    escapeValue: false,
  },
});

if (typeof document !== "undefined") {
  // Screen readers pronounce the interface by this; answers carry their own `lang`.
  document.documentElement.lang = i18n.language;
  i18n.on("languageChanged", (language) => {
    document.documentElement.lang = language;
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === LANGUAGE_STORAGE_KEY && (event.newValue === "id" || event.newValue === "en")) {
      void i18n.changeLanguage(event.newValue);
    }
  });
}

export async function setAppLanguage(lang: SupportedLanguage): Promise<void> {
  if (typeof window !== "undefined") {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  }
  await i18n.changeLanguage(lang);
}

export default i18n;
