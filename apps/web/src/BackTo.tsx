import { Icon } from "./Icons.tsx";
import { Button } from "./ui/button.tsx";

/**
 * The way out of a list opened from another page, kept in sight while it scrolls: an app added to a phone's Home Screen
 * has no Back button of the browser's.
 */
export function BackTo({ name, onBack }: { name: string; onBack: () => void }) {
  return (
    <div className="tw:sticky tw:top-14 tw:z-[8] tw:-my-2 tw:flex tw:bg-background tw:py-2 tw:max-lg:mx-0 tw:max-lg:px-4">
      <Button variant="outline" size="control" className="tw:pointer-coarse:h-11" onClick={onBack}>
        <Icon name="back" size={16} />
        Back to {name}
      </Button>
    </div>
  );
}
