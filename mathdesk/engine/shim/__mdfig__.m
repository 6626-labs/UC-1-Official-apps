## The one figure Math Desk draws. State lives here; the page gets the whole
## figure as a line starting with \001FIG each time it changes.
function r = __mdfig__ (op, varargin)
  persistent f = [];
  persistent held = false;
  if (isempty (f))
    f = __mdblank__ ();
  endif
  r = [];
  switch (op)
    case "prepare"
      if (! held)
        f = __mdblank__ ();
      endif
    case "add"
      s = varargin{1};
      s.index = numel (f.series);
      f.series{end+1} = s;
    case "set"
      f.(varargin{1}) = varargin{2};
    case "hold"
      switch (varargin{1})
        case "on"
          held = true;
        case "off"
          held = false;
        otherwise
          held = ! held;
      endswitch
    case "ishold"
      r = held;
    case "clear"
      f = __mdblank__ ();
      printf ("\001FIG\t{}\n");
    case "emit"
      printf ("\001FIG\t%s\n", __mdjson__ (f));
    case "get"
      r = f;
  endswitch
endfunction
