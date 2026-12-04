// The Base UI parts Home uses, as one frozen global: window.BaseUI.
// Each subpath is Base UI's own tree-shakeable ESM entry, so nothing else of
// the library is bundled. To add a part, export it here and rebuild.
import { Slider } from '@base-ui/react/slider';
import { Switch } from '@base-ui/react/switch';
import { Toggle } from '@base-ui/react/toggle'; // the items of a Toggle Group
import { ToggleGroup } from '@base-ui/react/toggle-group';
import { Tabs } from '@base-ui/react/tabs';
import { Toolbar } from '@base-ui/react/toolbar';
import { ScrollArea } from '@base-ui/react/scroll-area';
import { Drawer } from '@base-ui/react/drawer';
import { Popover } from '@base-ui/react/popover';
import { Menu } from '@base-ui/react/menu';
import { Tooltip } from '@base-ui/react/tooltip';
import { Toast } from '@base-ui/react/toast';
import { Button } from '@base-ui/react/button';
import { Checkbox } from '@base-ui/react/checkbox';
import { Select } from '@base-ui/react/select';
import { Field } from '@base-ui/react/field';

// An explicit assignment, not esbuild's globalName `var`, so the global exists
// however the classic script is executed (tag, indirect eval or Function).
globalThis.BaseUI = Object.freeze({
  version: __BASE_UI_VERSION__,
  Slider,
  Switch,
  Toggle,
  ToggleGroup,
  Tabs,
  Toolbar,
  ScrollArea,
  Drawer,
  Popover,
  Menu,
  Tooltip,
  Toast,
  Button,
  Checkbox,
  Select,
  Field,
});
