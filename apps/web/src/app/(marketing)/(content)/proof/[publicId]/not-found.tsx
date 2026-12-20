import { ErrorState } from "@/components/ui/error-state";

export default function MissingReceipt() {
  return (
    <ErrorState
      title="Receipt unavailable"
      body="This link is invalid or the buyer has stopped sharing it. Ask the buyer for a new link."
    />
  );
}
