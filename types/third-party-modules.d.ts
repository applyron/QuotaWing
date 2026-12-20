declare module 'react-i18next' {
  import type { ThirdPartyModule, i18n as I18nInstance } from 'i18next';

  export interface TFunction {
    (key: string): string;
    (key: string, defaultValue: string): string;
    (key: string, options: Record<string, unknown>): string;
    (key: string, defaultValue: string, options: Record<string, unknown>): string;
  }

  export interface UseTranslationResponse {
    t: TFunction;
    i18n: I18nInstance;
  }

  export function useTranslation(ns?: string | readonly string[]): UseTranslationResponse;
  export const initReactI18next: ThirdPartyModule;
}

declare module '@radix-ui/react-icons' {
  import type * as React from 'react';

  export interface IconProps extends React.SVGProps<SVGSVGElement> {
    color?: string;
  }

  export const Cross2Icon: React.ForwardRefExoticComponent<
    IconProps & React.RefAttributes<SVGSVGElement>
  >;
}

declare module '@tanstack/router-plugin/vite' {
  import type { PluginOption } from 'vite';

  export interface TanStackRouterViteOptions {
    target?: 'react' | string;
    autoCodeSplitting?: boolean;
    [key: string]: unknown;
  }

  export function tanstackRouter(options?: TanStackRouterViteOptions): PluginOption;
}
