/** Corner badge while uploads are waiting for a retry (SessionLogger queues failed uploads). */
export function UploadBadge({ pending }: { pending: number }) {
  if (pending === 0) return null;
  return (
    <div className="fk-uploadbadge" role="status">
      {pending} {pending === 1 ? 'log upload' : 'log uploads'} waiting · retrying
    </div>
  );
}
