function __mdsurface__ (kind, varargin)
  if (nargin < 2)
    error ("%s: Z is required", kind);
  endif
  if (numel (varargin) == 1)
    Z = varargin{1};
    [X, Y] = meshgrid (1:columns (Z), 1:rows (Z));
  else
    X = varargin{1}; Y = varargin{2}; Z = varargin{3};
    if (isvector (X) && isvector (Y))
      [X, Y] = meshgrid (X, Y);
    endif
  endif
  if (! size_equal (X, Y, Z))
    error ("%s: X, Y and Z must have the same size", kind);
  endif
  if (numel (Z) > 40000)
    error ("%s: the surface has %d points; use at most 40000 (for example 200 by 200)", kind, numel (Z));
  endif
  __mdfig__ ("prepare");
  __mdfig__ ("add", struct ("type", kind, "x", X, "y", Y, "z", Z, "name", ""));
  __mdfig__ ("emit");
endfunction
