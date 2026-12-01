import type { QueryClient } from '@tanstack/react-query';

export function invalidateSubscriptions(qc: QueryClient) {
  for (const prefix of ['client-subscription','booking-subscription','subscription-visits','subscription-first-booking','subscription-prepayment','clients-with-stats']) {
    void qc.invalidateQueries({ queryKey: [prefix] });
  }
}
