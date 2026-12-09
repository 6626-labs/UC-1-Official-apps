## -*- texinfo -*-
## @deftypefn {} {} bar (@var{y})
## @deftypefnx {} {} bar (@var{x}, @var{y})
## Draw vertical bars.
## @end deftypefn
function bar (x, y)
  if (nargin < 1)
    print_usage ();
  endif
  if (nargin < 2)
    y = x; x = 1:numel (y);
  endif
  if (numel (x) != numel (y))
    error ("bar: X and Y must have the same number of elements");
  endif
  __mdfig__ ("prepare");
  __mdfig__ ("add", struct ("type", "bar", "x", x(:).', "y", y(:).', "color", "", "name", ""));
  __mdfig__ ("emit");
endfunction
