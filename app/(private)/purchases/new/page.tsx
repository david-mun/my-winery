import { pageUser } from "@/lib/auth";
import { collection } from "@/lib/data";
import { ReceiptForm } from "@/components/forms";
export default async function NewPurchase({
  searchParams,
}: {
  searchParams: Promise<{ wine?: string }>;
}) {
  const [viewer, { wine }] = await Promise.all([pageUser(), searchParams]);
  const data = await collection(viewer, {
    wines: true,
    merchants: true,
    receipts: true,
    assets: true,
  });
  return (
    <>
      <h1>구매 기록 추가</h1>
      <section className="panel">
        <ReceiptForm data={data} wineId={wine} />
      </section>
    </>
  );
}
