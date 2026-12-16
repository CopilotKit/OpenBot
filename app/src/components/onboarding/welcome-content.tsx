import { IconCalendarTime, IconMail, IconRepeat } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { appConfig } from "@/lib/generated/application-config";

const examples = [
  { Icon: IconMail, text: "Draft replies in your inbox" },
  { Icon: IconCalendarTime, text: "Prepare for your next meeting" },
  { Icon: IconRepeat, text: "Send you a weekly report" },
];

export function WelcomeContent({
  onStart,
  dataLocation,
}: {
  onStart: () => void;
  dataLocation?: string;
}) {
  return (
    <div className="flex flex-col items-start gap-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold">
          Welcome to {appConfig.brand.productName}
        </h1>
        <p className="text-pretty text-muted-foreground">
          Give your Bots work in the apps you already use.
        </p>
      </div>
      <ul className="flex flex-col gap-3 text-sm">
        {examples.map(({ Icon, text }) => (
          <li className="flex items-center gap-3" key={text}>
            <Icon aria-hidden className="size-5 text-muted-foreground" />
            {text}
          </li>
        ))}
      </ul>
      {dataLocation && (
        <p className="text-sm text-muted-foreground">{dataLocation}</p>
      )}
      <Button onClick={onStart}>Get started</Button>
    </div>
  );
}
