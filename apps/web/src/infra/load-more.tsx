import { Trans } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";

interface PagedList {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => Promise<unknown>;
}

export function LoadMore({ list }: { list: PagedList }) {
  if (!list.hasNextPage) {
    return null;
  }
  return (
    <div>
      <Button variant="outline" isLoading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
        <Trans>Load more</Trans>
      </Button>
    </div>
  );
}
