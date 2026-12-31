import { Icon } from "./Icons.tsx";
import { Button } from "./ui/button.tsx";

/**
 * The way out of a list opened from another page: an app added to a phone's Home Screen has no Back button of the
 * browser's. It stays in sight while a phone's list scrolls. Not on a wide screen, where it would cover the docked
 * details panel's top.
 */
export function BackTo({ name, onBack }: { name: string; onBack: () => void }) {
  return (
    <div className="tw:-my-2 tw:flex tw:bg-background tw:py-2 tw:max-lg:sticky tw:max-lg:top-14 tw:max-lg:z-[8] tw:max-lg:mx-0 tw:max-lg:px-4">
      <Button variant="outline" size="control" className="tw:pointer-coarse:h-11" onClick={onBack}>
        <Icon name="back" size={16} />
        Back to {name}
      </Button>
    </div>
  );
}
