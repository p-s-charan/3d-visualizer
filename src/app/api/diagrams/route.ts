import { connection } from "next/server";
import { list } from "@/lib/anatomy/cache";

export async function GET() {
  await connection(); // always read the cache at request time
  return Response.json({ entries: await list() });
}
