## -*- texinfo -*-
## @deftypefn {} {} hist (@var{y})
## @deftypefnx {} {} hist (@var{y}, @var{nbins})
## @deftypefnx {} {[@var{counts}, @var{centers}] =} hist (@dots{})
## Histogram. With output arguments it returns the counts and bin centres and
## draws nothing. The default is 10 bins.
## @end deftypefn
function [nn, xx] = hist (y, nb)
  if (nargin < 1)
    print_usage ();
  endif
  if (nargin < 2) nb = 10; endif
  y = y(:); y = y(! isnan (y));
  lo = min (y); hi = max (y);
  if (lo == hi) lo -= 0.5; hi += 0.5; endif
  w = (hi - lo) / nb;
  centers = lo + w * ((1:nb) - 0.5);
  idx = min (max (floor ((y - lo) / w) + 1, 1), nb);
  counts = accumarray (idx, 1, [nb, 1]).';
  if (nargout > 0)
    nn = counts; xx = centers;
    return;
  endif
  __mdfig__ ("prepare");
  __mdfig__ ("add", struct ("type", "hist", "x", centers, "y", counts, "width", w, "color", "", "name", ""));
  __mdfig__ ("emit");
endfunction
