import { IconSearch } from "@/components/icons";
import { InputGroupAddon } from "@/components/ui/input-group";
import { SearchInput } from "@/components/ui/search-input";

/**
 * A configuration page's search in the new design: the design's 44px pale box with the glass at its
 * start, drawn on `SearchInput`, so it clears with its × and with Escape as every search box in
 * OpenBot does (app/tests/search-clear-guard.test.ts). Its look is redesign-page.css's
 * `[data-slot=page-search]`; a page draws this, never a bare `<input>` of its own.
 */
export function PageSearch({
  id,
  label,
  onChange,
  placeholder,
  value,
}: {
  id?: string;
  label: string;
  onChange: (value: string) => void;
  placeholder: string;
  value: string;
}) {
  return (
    <div data-slot="page-search">
      <SearchInput
        aria-label={label}
        autoComplete="off"
        id={id}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        value={value}
      >
        <InputGroupAddon>
          <IconSearch aria-hidden="true" />
        </InputGroupAddon>
      </SearchInput>
    </div>
  );
}
