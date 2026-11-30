/** The subset of the Web Storage API our persistence modules need, injected
 * so the logic is testable without a browser. */
export interface KeyValueStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}
