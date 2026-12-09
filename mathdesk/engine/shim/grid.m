## grid on, grid off, or grid to toggle.
function grid (mode)
  f = __mdfig__ ("get");
  if (nargin == 0)
    v = ! f.grid;
  else
    v = strcmpi (mode, "on");
  endif
  __mdfig__ ("set", "grid", v);
  __mdfig__ ("emit");
endfunction
