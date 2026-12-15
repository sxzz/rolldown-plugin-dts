export interface Thing {
  readonly id: string
}
declare const ThingResource: {
  make: (id: string) => Thing
}
export { ThingResource as Thing }
export declare const make: typeof ThingResource.make
