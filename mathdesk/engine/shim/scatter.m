## -*- texinfo -*-
## @deftypefn {} {} scatter (@var{x}, @var{y})
## @deftypefnx {} {} scatter (@var{x}, @var{y}, @var{size})
## @deftypefnx {} {} scatter (@var{x}, @var{y}, @var{size}, @var{color})
## Draw points. @var{color} is a letter such as @qcode{"r"}.
## @end deftypefn
function scatter (x, y, sz, c)
  if (nargin < 2)
    print_usage ();
  endif
  if (numel (x) != numel (y))
    error ("scatter: X and Y must have the same number of elements");
  endif
  if (nargin < 3 || isempty (sz)) sz = 36; endif
  if (nargin < 4) c = ""; endif
  __mdfig__ ("prepare");
  s = struct ("type", "scatter", "x", __mdseries__ (x), "y", __mdseries__ (y), ...
              "color", c, "size", sz(1), "name", "");
  __mdfig__ ("add", s);
  __mdfig__ ("emit");
endfunction
