import { cookies } from "next/headers";
import { PAGE_SIZE, PAGE_SIZE_COOKIE, parsePageSize } from "@/lib/filters";

/** The signed-in user's chosen list page size (25/50/100), from the cookie the
 *  pager's "Rows per page" control writes. Outside a request (scripts, tests)
 *  it falls back to the default. */
export async function listPageSize(): Promise<number> {
  try {
    return parsePageSize((await cookies()).get(PAGE_SIZE_COOKIE)?.value);
  } catch {
    return PAGE_SIZE;
  }
}
