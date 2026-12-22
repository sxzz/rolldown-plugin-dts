// index.d.ts
/// <reference types="react" />
/// <reference lib="es2020.intl" />
/// <reference path="./globals.d.ts" />
/// <reference preserve="true" lib="dom" />
declare type JSXElements$1 = keyof JSX.IntrinsicElements;
declare const a: JSXElements$1[];
declare type JSXElements = keyof JSX.IntrinsicElements;
declare const b: JSXElements[];
export { a, b };