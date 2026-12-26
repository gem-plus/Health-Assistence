import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import Orb from "./Orb";

function makeGl(loseContext) {
  return {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    ACTIVE_UNIFORMS: 5,
    ARRAY_BUFFER: 6,
    STATIC_DRAW: 7,
    FLOAT: 8,
    TRIANGLES: 9,
    createShader: vi.fn(() => ({})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    getShaderInfoLog: vi.fn(() => ""),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({})),
    attachShader: vi.fn(),
    bindAttribLocation: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn((_program, param) => (param === 4 ? true : 0)),
    getProgramInfoLog: vi.fn(() => ""),
    deleteProgram: vi.fn(),
    createBuffer: vi.fn(() => ({})),
    createVertexArray: vi.fn(() => ({})),
    bindVertexArray: vi.fn(),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    getExtension: vi.fn((name) =>
      name === "WEBGL_lose_context" ? { loseContext } : null,
    ),
    viewport: vi.fn(),
    useProgram: vi.fn(),
    uniform1f: vi.fn(),
    uniform2f: vi.fn(),
    uniform3fv: vi.fn(),
    drawArrays: vi.fn(),
    deleteBuffer: vi.fn(),
    deleteVertexArray: vi.fn(),
  };
}

describe("Orb WebGL lifecycle", () => {
  let gls;
  let loseContextMocks;
  let originalGetContext;
  let resizeObserverDisconnect;
  let intersectionObserverDisconnect;

  beforeEach(() => {
    gls = [];
    loseContextMocks = [];
    originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = vi.fn((type) => {
      if (type === "webgl2") {
        const loseContext = vi.fn();
        const gl = makeGl(loseContext);
        loseContextMocks.push(loseContext);
        gls.push(gl);
        return gl;
      }
      if (type === "2d") {
        return {
          clearRect: vi.fn(),
          fillRect: vi.fn(),
          getImageData: vi.fn(() => ({ data: [0, 102, 204, 255] })),
        };
      }
      return null;
    });
    resizeObserverDisconnect = vi.fn();
    intersectionObserverDisconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = vi.fn();
        disconnect = resizeObserverDisconnect;
      },
    );
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe = vi.fn();
        disconnect = intersectionObserverDisconnect;
      },
    );
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
  });

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("survives StrictMode remount with a fresh canvas and disposes fully on unmount", () => {
    const onFailure = vi.fn();
    const { container, unmount } = render(
      <StrictMode>
        <Orb interactive={false} onFailure={onFailure} />
      </StrictMode>,
    );

    expect(onFailure).not.toHaveBeenCalled();
    expect(gls).toHaveLength(2);
    expect(loseContextMocks[0]).toHaveBeenCalledTimes(1);
    expect(loseContextMocks[1]).not.toHaveBeenCalled();
    expect(container.querySelectorAll("canvas")).toHaveLength(1);

    unmount();

    expect(loseContextMocks[1]).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll("canvas")).toHaveLength(0);
    expect(cancelAnimationFrame).toHaveBeenCalled();
    expect(resizeObserverDisconnect).toHaveBeenCalledTimes(2);
    expect(intersectionObserverDisconnect).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("enables cursor-follow listeners when interactive and removes them on unmount", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const { unmount } = render(<Orb interactive={true} followCursor={true} />);

    const moveHandler = add.mock.calls.find(([type]) => type === "pointermove")?.[1];
    expect(typeof moveHandler).toBe("function");

    moveHandler({ clientX: 120, clientY: 80 });
    expect(requestAnimationFrame).toHaveBeenCalled();

    unmount();

    expect(
      remove.mock.calls.some(
        ([type, handler]) => type === "pointermove" && handler === moveHandler,
      ),
    ).toBe(true);
    expect(loseContextMocks[0]).toHaveBeenCalledTimes(1);
  });
});
