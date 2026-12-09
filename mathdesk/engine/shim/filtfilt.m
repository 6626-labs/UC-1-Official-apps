## -*- texinfo -*-
## @deftypefn {} {@var{y} =} filtfilt (@var{b}, @var{a}, @var{x})
## Zero-phase filtering: filter forwards, then backwards. The start and end
## are padded by reflection to reduce edge effects. Math Desk's own version.
## @end deftypefn
function y = filtfilt (b, a, x)
  if (nargin != 3)
    print_usage ();
  endif
  b = b(:).'; a = a(:).'; x = x(:);
  n = max (numel (a), numel (b));
  pad = min (numel (x) - 1, 3 * (n - 1));
  if (pad > 0)
    xp = [2 * x(1) - x(pad+1:-1:2); x(:); 2 * x(end) - x(end-1:-1:end-pad)];
  else
    xp = x(:);
  endif
  y = filter (b, a, xp);
  y = flipud (filter (b, a, flipud (y)));
  if (pad > 0)
    y = y(pad+1:end-pad);
  endif
endfunction
