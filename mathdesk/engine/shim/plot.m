## -*- texinfo -*-
## @deftypefn {} {} plot (@var{y})
## @deftypefnx {} {} plot (@var{x}, @var{y})
## @deftypefnx {} {} plot (@var{x}, @var{y}, @var{fmt})
## @deftypefnx {} {} plot (@var{x1}, @var{y1}, @var{x2}, @var{y2}, @dots{})
## @deftypefnx {} {} plot (@dots{}, @var{property}, @var{value})
## Draw lines. A matrix gives one line per column. The format string sets
## colour, line and marker, for example @qcode{"r--o"}.
## Properties: LineWidth, Color, LineStyle, Marker, DisplayName.
## @end deftypefn
function plot (varargin)
  if (nargin == 0)
    print_usage ();
  endif
  __mdfig__ ("prepare");
  args = varargin;
  i = 1;
  while (i <= numel (args))
    a = args{i};
    if (ischar (a))
      error ("plot: unexpected text argument '%s'", a);
    endif
    if (i + 1 <= numel (args) && isnumeric (args{i+1}) && ! ischar (args{i+1}))
      x = a; y = args{i+1}; i += 2;
    else
      y = a; x = []; i += 1;
    endif
    fmt = "";
    if (i <= numel (args) && ischar (args{i}) && ! any (strcmpi (args{i}, {"LineWidth", "Color", "LineStyle", "Marker", "DisplayName", "MarkerSize"})))
      fmt = args{i}; i += 1;
    endif
    props = struct ();
    while (i + 1 <= numel (args) && ischar (args{i}))
      props.(lower (args{i})) = args{i+1};
      i += 2;
    endwhile
    if (isvector (y) && ! isempty (y))
      y = y(:);
    endif
    if (isempty (x))
      x = (1:rows (y)).';
    elseif (isvector (x))
      x = x(:);
    endif
    if (columns (x) == 1 && columns (y) > 1)
      x = repmat (x, 1, columns (y));
    endif
    if (rows (x) != rows (y))
      error ("plot: X and Y must have the same number of rows (%d and %d)", rows (x), rows (y));
    endif
    [c, l, m] = __mdstyle__ (fmt);
    for k = 1:columns (y)
      s = struct ("type", "line", "x", __mdseries__ (x(:,k)), "y", __mdseries__ (y(:,k)), ...
                  "color", c, "line", l, "marker", m, "width", 1.5, "name", "");
      if (isfield (props, "linewidth")) s.width = props.linewidth; endif
      if (isfield (props, "color")) s.color = props.color; endif
      if (isfield (props, "linestyle")) s.line = props.linestyle; endif
      if (isfield (props, "marker")) s.marker = props.marker; endif
      if (isfield (props, "displayname")) s.name = props.displayname; endif
      if (! isempty (m) && isempty (l))
        s.line = "none";
      endif
      __mdfig__ ("add", s);
    endfor
  endwhile
  __mdfig__ ("emit");
endfunction
