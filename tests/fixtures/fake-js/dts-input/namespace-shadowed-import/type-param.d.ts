import type { Response as ResponseData } from './dep.js'

export declare namespace CreateOne {
  interface Response {
    data: ResponseData
  }
  interface Box<Response> {
    value: Response
  }
}
