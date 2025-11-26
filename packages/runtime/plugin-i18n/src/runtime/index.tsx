import {
  type RuntimePlugin,
  type TRuntimeContext,
  isBrowser,
  useRuntimeContext,
} from '@modern-js/runtime';
import { merge } from '@modern-js/runtime-utils/merge';
import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  BaseBackendOptions,
  BaseLocaleDetectionOptions,
} from '../shared/type';
import { ModernI18nProvider } from './context';
import type { I18nInitOptions, I18nInstance } from './i18n';
import { getI18nInstance } from './i18n';
import { mergeBackendOptions } from './i18n/backend';
import { useI18nextBackend } from './i18n/backend/middleware';
import {
  cacheUserLanguage,
  detectLanguageWithPriority,
  exportServerLngToWindow,
  mergeDetectionOptions,
} from './i18n/detection';
import { useI18nextLanguageDetector } from './i18n/detection/middleware';
import { getI18nextProvider, getInitReactI18next } from './i18n/instance';
import {
  ensureLanguageMatch,
  initializeI18nInstance,
  setupClonedInstance,
} from './i18n/utils';
import { detectLanguageFromPath } from './utils';

export type { I18nSdkLoader, I18nSdkLoadOptions } from '../shared/type';
export type { Resources } from './i18n/instance';

export interface I18nPluginOptions {
  entryName?: string;
  localeDetection?: BaseLocaleDetectionOptions;
  backend?: BaseBackendOptions;
  i18nInstance?: I18nInstance;
  changeLanguage?: (lang: string) => void;
  initOptions?: I18nInitOptions;
  [key: string]: any;
}

const getPathname = (context: TRuntimeContext): string => {
  if (isBrowser()) {
    return window.location.pathname;
  }
  return context.ssrContext?.request?.pathname || '/';
};

interface RuntimeContextWithI18n extends TRuntimeContext {
  i18nInstance?: I18nInstance;
}

export const i18nPlugin = (options: I18nPluginOptions): RuntimePlugin => ({
  name: '@modern-js/plugin-i18n',
  setup: api => {
    const {
      entryName,
      i18nInstance: userI18nInstance,
      initOptions: userInitOptions,
      localeDetection,
      backend,
    } = options;
    const {
      localePathRedirect = false,
      i18nextDetector = true,
      languages = [],
      fallbackLanguage = 'en',
      detection,
      ignoreRedirectRoutes,
    } = localeDetection || {};
    const { enabled: backendEnabled = false } = backend || {};
    let I18nextProvider: React.FunctionComponent<any> | null;

    api.onBeforeRender(async context => {
      let i18nInstance = await getI18nInstance(userI18nInstance);
      const { i18n: otherConfig } = api.getRuntimeConfig();
      const { initOptions: otherInitOptions } = otherConfig || {};
      const initOptions = merge(otherInitOptions || {}, userInitOptions || {});
      const initReactI18next = await getInitReactI18next();
      I18nextProvider = await getI18nextProvider();
      if (initReactI18next) {
        i18nInstance.use(initReactI18next);
      }

      const pathname = getPathname(context);

      // Register LanguageDetector before init()
      if (i18nextDetector) {
        useI18nextLanguageDetector(i18nInstance);
      }

      const mergedDetection = mergeDetectionOptions(
        i18nextDetector,
        detection,
        localePathRedirect,
        initOptions,
      );
      const mergedBackend = mergeBackendOptions(backend, initOptions);

      // Register Backend before init() if needed
      if (backendEnabled) {
        useI18nextBackend(i18nInstance, mergedBackend);
      }

      // Detect language with priority: SSR data > path > i18next detector > fallback
      const { finalLanguage } = await detectLanguageWithPriority(i18nInstance, {
        languages,
        fallbackLanguage,
        localePathRedirect,
        i18nextDetector,
        detection,
        userInitOptions: initOptions,
        pathname,
        ssrContext: context.ssrContext,
      });

      // Initialize i18n instance if not already initialized
      await initializeI18nInstance(
        i18nInstance,
        finalLanguage,
        fallbackLanguage,
        languages,
        mergedDetection,
        mergedBackend,
        initOptions,
      );

      if (!isBrowser() && i18nInstance.cloneInstance) {
        i18nInstance = i18nInstance.cloneInstance();
        await setupClonedInstance(
          i18nInstance,
          finalLanguage,
          fallbackLanguage,
          languages,
          backendEnabled,
          backend,
          i18nextDetector,
          detection,
          localePathRedirect,
          initOptions,
        );
      }

      if (localePathRedirect) {
        await ensureLanguageMatch(i18nInstance, finalLanguage);
      }

      if (!isBrowser()) {
        exportServerLngToWindow(context, finalLanguage);
      }
      context.i18nInstance = i18nInstance;
    });

    api.wrapRoot(App => {
      return props => {
        const runtimeContext = useRuntimeContext() as RuntimeContextWithI18n;
        const i18nInstance = runtimeContext.i18nInstance;
        const initialLang = useMemo(
          () =>
            i18nInstance?.language ||
            (localeDetection?.fallbackLanguage ?? 'en'),
          [i18nInstance?.language, localeDetection?.fallbackLanguage],
        );
        const [lang, setLang] = useState(initialLang);

        // Sync translator language with i18n instance language
        useEffect(() => {
          if (i18nInstance?.language) {
            const translator = (i18nInstance as any).translator;
            if (translator) {
              translator.language = i18nInstance.language;
            }
          }
        }, [i18nInstance?.language]);

        // Handle language detection and updates
        const runtimeContextRef = useRef(runtimeContext);
        runtimeContextRef.current = runtimeContext;

        useEffect(() => {
          if (!i18nInstance) {
            return;
          }

          if (localePathRedirect) {
            const currentPathname = getPathname(runtimeContextRef.current);
            const pathDetection = detectLanguageFromPath(
              currentPathname,
              languages,
              localePathRedirect,
            );
            if (pathDetection.detected && pathDetection.language) {
              const currentLang = pathDetection.language;
              if (currentLang !== lang) {
                setLang(currentLang);
                i18nInstance.setLang?.(currentLang);
                i18nInstance.changeLanguage?.(currentLang);
                if (isBrowser()) {
                  const detectionOptions = i18nInstance.options?.detection;
                  cacheUserLanguage(
                    i18nInstance,
                    currentLang,
                    detectionOptions,
                  );
                }
              }
            }
          } else {
            const instanceLang = i18nInstance.language;
            if (instanceLang && instanceLang !== lang) {
              setLang(instanceLang);
            }
          }
        }, [i18nInstance, localePathRedirect, languages, lang]);

        const contextValue = useMemo(() => {
          if (!i18nInstance) {
            // Return a minimal context value when i18nInstance is not available
            return {
              language: lang,
              i18nInstance: {} as I18nInstance,
              entryName,
              languages,
              localePathRedirect,
              ignoreRedirectRoutes,
              updateLanguage: setLang,
            };
          }
          return {
            language: lang,
            i18nInstance,
            entryName,
            languages,
            localePathRedirect,
            ignoreRedirectRoutes,
            updateLanguage: setLang,
          };
        }, [
          lang,
          i18nInstance,
          entryName,
          languages,
          localePathRedirect,
          ignoreRedirectRoutes,
        ]);

        const appContent = (
          <ModernI18nProvider value={contextValue}>
            <App {...props} />
          </ModernI18nProvider>
        );

        if (!i18nInstance) {
          return appContent;
        }

        return I18nextProvider ? (
          <I18nextProvider i18n={i18nInstance}>{appContent}</I18nextProvider>
        ) : (
          appContent
        );
      };
    });
  },
});

export { useModernI18n } from './context';
export { I18nLink } from './I18nLink';
export default i18nPlugin;
